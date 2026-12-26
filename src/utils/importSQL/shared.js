import { Parser } from "@drawdb/node-sql-parser";
import { nanoid } from "nanoid";
import { DB } from "../../data/constants";

const exprParser = new Parser();

// The parser keeps the doubled quote that escapes a ' inside a single-quoted
// string ('it''s'), so it has to be turned back into one quote when stored.
export function stringValue(node) {
  if (node?.type === "single_quote_string" && typeof node.value === "string") {
    return node.value.replaceAll("''", "'");
  }
  return node?.value;
}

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
    let expr = "";
    expr = ast.name;
    if (ast.args) {
      expr +=
        "(" +
        ast.args.value
          .map((v) => {
            if (v.type === "column_ref") return "`" + v.column + "`";
            if (
              v.type === "single_quote_string" ||
              v.type === "double_quote_string"
            )
              return "'" + v.value + "'";
            return v.value;
          })
          .join(", ") +
        ")";
    }
    return expr;
  } else if (ast.type === "column_ref") {
    return quoteColumn(ast.column, db);
  } else if (ast.type === "expr_list") {
    return ast.value
      .map((v) => (v.type === "null" ? "NULL" : buildSQLFromAST(v, db)))
      .join(" AND ");
  } else {
    return typeof ast.value === "string" ? "'" + ast.value + "'" : ast.value;
  }
}
