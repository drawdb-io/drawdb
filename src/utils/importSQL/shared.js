import { Parser } from "@drawdb/node-sql-parser";
import { nanoid } from "nanoid";
import { DB } from "../../data/constants";

const exprParser = new Parser();

export function exprToSQL(expr, db) {
  if (expr.type === "column_ref")
    return expr.column?.expr?.value ?? expr.column;
  try {
    return exprParser.exprToSQL(expr, { database: db });
  } catch {
    return "";
  }
}

export function referencedFieldNames(definition, endTable, columnName) {
  if (definition?.length) return definition.map(columnName);
  return endTable.fields.filter((f) => f.primary).map((f) => f.name);
}

export function tableName(tableRef) {
  return tableRef.table ?? tableRef.expr?.name?.name?.[0]?.value;
}

export function copiedFields(e, tables, existingTables, columnName) {
  const findTable = (name) =>
    findReferencedTable(tables, null, name, existingTables);

  if (e.like) {
    const source = findTable(e.like.table[0].table);
    return (source?.fields ?? []).map((f) => ({ ...f, id: nanoid() }));
  }

  const query = e.query_expr;
  if (query?.type !== "select" || query.from?.length !== 1) return [];
  const source = findTable(query.from[0].table);
  if (!source) return [];

  const picked = query.columns.flatMap((c) => {
    if (c.expr?.type !== "column_ref") return [];
    const name = columnName(c.expr);
    if (name === "*") return source.fields;
    const field = source.fields.find((f) => f.name === name);
    return field ? [{ ...field, name: c.as ?? field.name }] : [];
  });
  return picked.map((f) => ({
    ...f,
    id: nanoid(),
    primary: false,
    unique: false,
    increment: false,
  }));
}

export function findReferencedTable(
  tables,
  currentTable,
  name,
  existingTables = [],
) {
  if (currentTable && currentTable.name === name) return currentTable;
  return (
    tables.find((table) => table.name === name) ??
    existingTables.find((table) => table.name === name)
  );
}

function quoteColumn(str, db) {
  switch (db) {
    case DB.MYSQL:
      return `\`${str}\``;
    case DB.SQLITE:
      return `"${str}"`;
    case DB.POSTGRES:
      return `"${str}"`;
    case DB.MSSQL:
      return `[${str}]`;
    case DB.MARIADB:
      return `\`${str}\``;
  }
}

// node-sql-parser reports identifiers either as a plain string or, for the
// dialects that support quoted/qualified names, as `{ expr: { value } }`.
function columnName(column) {
  if (typeof column === "string") return column;
  return column?.expr?.value ?? column?.value ?? "";
}

// Function names arrive as `{ name: [{ value: "LENGTH" }, ...] }`.
function functionName(name) {
  if (typeof name === "string") return name;
  const parts = name?.name;
  if (Array.isArray(parts)) return parts.map((p) => p?.value ?? "").join(".");
  return name?.value ?? "";
}

function stringLiteral(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

export function buildSQLFromAST(ast, db = DB.MYSQL) {
  if (ast.type === "unary_expr") {
    const expression = `${ast.operator} ${buildSQLFromAST(ast.expr, db)}`;
    return ast.parentheses ? `(${expression})` : expression;
  }

  if (ast.type === "binary_expr") {
    const leftSQL = buildSQLFromAST(ast.left, db);
    const rightSQL =
      (ast.operator === "IN" || ast.operator === "NOT IN") &&
      ast.right.type === "expr_list"
        ? `(${ast.right.value
            .map((v) => (v.type === "null" ? "NULL" : buildSQLFromAST(v, db)))
            .join(", ")})`
        : buildSQLFromAST(ast.right, db);
    const expression = `${leftSQL} ${ast.operator} ${rightSQL}`;
    return ast.parentheses ? `(${expression})` : expression;
  }

  if (ast.type === "function") {
    let expr = functionName(ast.name);
    if (ast.args) {
      expr +=
        "(" +
        ast.args.value
          .map((v) => {
            if (v.type === "column_ref")
              return quoteColumn(columnName(v.column), db);
            if (
              v.type === "single_quote_string" ||
              v.type === "double_quote_string"
            )
              return stringLiteral(v.value);
            return v.value;
          })
          .join(", ") +
        ")";
    }
    return expr;
  } else if (ast.type === "column_ref") {
    return quoteColumn(columnName(ast.column), db);
  } else if (ast.type === "expr_list") {
    return ast.value
      .map((v) => (v.type === "null" ? "NULL" : buildSQLFromAST(v, db)))
      .join(" AND ");
  } else {
    return typeof ast.value === "string" ? stringLiteral(ast.value) : ast.value;
  }
}
