import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Parser } from "oracle-sql-parser";
import { createServer } from "vite";

let server;
let importSQL;
let DB;
let Cardinality;
let Constraint;

before(async () => {
  server = await createServer({
    configFile: false,
    // Match Vite's CommonJS interoperability for the shared SQL parser.
    ssr: {
      noExternal: ["@drawdb/node-sql-parser"],
      optimizeDeps: { include: ["@drawdb/node-sql-parser"] },
    },
    server: { middlewareMode: true, ws: false },
    appType: "custom",
  });
  ({ importSQL } = await server.ssrLoadModule("/src/utils/importSQL/index.js"));
  ({ DB, Cardinality, Constraint } = await server.ssrLoadModule(
    "/src/data/constants.js",
  ));
});

after(async () => {
  await server?.close();
});

function importOracle(sql, existingTables = []) {
  return importSQL(
    new Parser().parse(sql),
    DB.ORACLESQL,
    DB.ORACLESQL,
    existingTables,
  );
}

function checkRelationship(
  diagram,
  startTable,
  startColumn,
  endTable,
  endColumn,
) {
  assert.equal(diagram.relationships.length, 1);
  const [relationship] = diagram.relationships;
  const start = startTable.fields.find((field) => field.name === startColumn);
  const end = endTable.fields.find((field) => field.name === endColumn);
  assert.equal(relationship.startTableId, startTable.id);
  assert.equal(relationship.endTableId, endTable.id);
  assert.equal(relationship.startFieldId, start.id);
  assert.equal(relationship.endFieldId, end.id);
  assert.deepEqual(relationship.fields, [
    { startFieldId: start.id, endFieldId: end.id },
  ]);
  return relationship;
}

test("imports an unnamed inline Oracle foreign key", () => {
  const diagram = importOracle(`
    CREATE TABLE customers (id NUMBER PRIMARY KEY, name VARCHAR2(100) NOT NULL);
    CREATE TABLE orders (id NUMBER PRIMARY KEY, customer_id NUMBER REFERENCES customers(id));
  `);
  const [customers, orders] = diagram.tables;
  assert.equal(customers.fields[0].primary, true);
  assert.equal(customers.fields[1].notNull, true);
  const relationship = checkRelationship(
    diagram,
    orders,
    "customer_id",
    customers,
    "id",
  );
  assert.equal(relationship.name, "fk_orders_customer_id_customers");
  assert.equal(relationship.cardinality, Cardinality.MANY_TO_ONE);
  assert.equal(relationship.deleteConstraint, Constraint.NONE);
});

test("preserves a named inline foreign key, uniqueness and delete action", () => {
  const diagram = importOracle(`
    CREATE TABLE parents (id NUMBER PRIMARY KEY);
    CREATE TABLE children (
      parent_id NUMBER NOT NULL UNIQUE CONSTRAINT fk_named REFERENCES parents(id) ON DELETE CASCADE
    );
  `);
  const [parents, children] = diagram.tables;
  const relationship = checkRelationship(
    diagram,
    children,
    "parent_id",
    parents,
    "id",
  );
  assert.equal(children.fields[0].notNull, true);
  assert.equal(children.fields[0].unique, true);
  assert.equal(relationship.name, "fk_named");
  assert.equal(relationship.cardinality, Cardinality.ONE_TO_ONE);
  assert.equal(relationship.deleteConstraint, Constraint.CASCADE);
});

test("resolves inline self references to a later column", () => {
  const diagram = importOracle(`CREATE TABLE employees (
    manager_id NUMBER REFERENCES employees(id), id NUMBER PRIMARY KEY
  );`);
  const [employees] = diagram.tables;
  checkRelationship(diagram, employees, "manager_id", employees, "id");
});

test("resolves an implicit referenced primary key on an existing table", () => {
  const [customers] = importOracle(
    "CREATE TABLE customers (id NUMBER PRIMARY KEY);",
  ).tables;
  const diagram = importOracle(
    "CREATE TABLE orders (customer_id NUMBER REFERENCES customers);",
    [customers],
  );
  checkRelationship(diagram, diagram.tables[0], "customer_id", customers, "id");
});

test("preserves a table-level composite foreign key", () => {
  const diagram = importOracle(`
    CREATE TABLE parents (a NUMBER, b NUMBER);
    CREATE TABLE children (a NUMBER, b NUMBER, CONSTRAINT fk_pair FOREIGN KEY (a, b) REFERENCES parents(a, b) ON DELETE SET NULL);
  `);
  const [parents, children] = diagram.tables;
  assert.equal(diagram.relationships.length, 1);
  const [relationship] = diagram.relationships;
  assert.equal(relationship.name, "fk_pair");
  assert.equal(relationship.deleteConstraint, Constraint.SET_NULL);
  assert.deepEqual(
    relationship.fields,
    children.fields.map((field, index) => ({
      startFieldId: field.id,
      endFieldId: parents.fields[index].id,
    })),
  );
});

test("keeps columns with unresolved inline foreign keys", () => {
  const diagram = importOracle(`CREATE TABLE orders (
    id NUMBER PRIMARY KEY, customer_id NUMBER NOT NULL REFERENCES missing_table(id)
  );`);
  assert.equal(diagram.tables.length, 1);
  assert.deepEqual(
    diagram.tables[0].fields.map((field) => field.name),
    ["id", "customer_id"],
  );
  assert.equal(diagram.tables[0].fields[1].notNull, true);
  assert.equal(diagram.relationships.length, 0);
});
