import { isFunction, isKeyword, getRelationshipFields } from "../utils";

import { DB } from "../../data/constants";
import { dbToTypes } from "../../data/datatypes";

export function getFkColumnNames(relationship, startTable, endTable) {
  const pairs = getRelationshipFields(relationship);
  const startColumns = pairs.map(
    (p) => startTable?.fields.find((f) => f.id === p.startFieldId)?.name,
  );
  const endColumns = pairs.map(
    (p) => endTable?.fields.find((f) => f.id === p.endFieldId)?.name,
  );
  return { startColumns, endColumns };
}

const POSTGRES_TEXT_TYPES = new Set(["CHAR", "VARCHAR", "TEXT"]);
const POSTGRES_WHITESPACE_DEFAULT_TYPES = new Set([
  "CHAR",
  "VARCHAR",
  "TEXT",
  "BYTEA",
]);

export function isPostgresTextType(field, database = DB.GENERIC) {
  return (
    database === DB.POSTGRES &&
    !field?.isArray &&
    POSTGRES_TEXT_TYPES.has(field?.type)
  );
}

export function hasDefault(field, database = DB.GENERIC) {
  if (
    field.default === "" ||
    field.default === null ||
    field.default === undefined
  ) {
    return false;
  }

  if (
    database === DB.POSTGRES &&
    typeof field.default === "string" &&
    field.default.trim() === ""
  ) {
    return !field.isArray && POSTGRES_WHITESPACE_DEFAULT_TYPES.has(field.type);
  }

  return true;
}

export function parseDefault(field, database = DB.GENERIC) {
  if (typeof field.default !== "string") {
    return field.default;
  }

  const typeInfo = dbToTypes[database][field.type];
  if (
    isFunction(field.default) ||
    isKeyword(field.default) ||
    (typeInfo && !typeInfo.hasQuotes)
  ) {
    return field.default;
  }

  if (isPostgresTextType(field, database) && field.default === "''") {
    return "''";
  }

  return `'${escapeQuotes(field.default)}'`;
}

export function escapeQuotes(str) {
  return str.replace(/[']/g, "'$&");
}

export function exportFieldComment(comment) {
  if (comment === "") {
    return "";
  }

  return comment
    .split("\n")
    .map((commentLine) => `\t-- ${commentLine}\n`)
    .join("");
}

export function uniqueConstraintClause(table, quote) {
  const constraints = (table.uniqueConstraints || []).filter(
    (uc) => Array.isArray(uc.fields) && uc.fields.length > 0,
  );
  if (constraints.length === 0) return "";

  return (
    ",\n" +
    constraints
      .map(
        (uc) =>
          `\tCONSTRAINT ${quote(uc.name)} UNIQUE (${uc.fields
            .map((f) => quote(f))
            .join(", ")})`,
      )
      .join(",\n")
  );
}

export function getInlineFK(table, obj) {
  let fks = [];
  obj.references.forEach((r) => {
    if (r.startTableId === table.id) {
      const endTable = obj.tables.find((t) => t.id === r.endTableId);
      const { startColumns, endColumns } = getFkColumnNames(r, table, endTable);
      fks.push(
        `\tFOREIGN KEY (${startColumns
          .map((c) => `"${c}"`)
          .join(", ")}) REFERENCES "${endTable?.name}"(${endColumns
          .map((c) => `"${c}"`)
          .join(
            ", ",
          )})\n\tON UPDATE ${r.updateConstraint.toUpperCase()} ON DELETE ${r.deleteConstraint.toUpperCase()}`,
      );
    }
  });
  return fks.join(",\n");
}
