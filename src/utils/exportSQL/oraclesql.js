import { appendViews } from "../views";
import { dbToTypes } from "../../data/datatypes";
import {
  exportFieldComment,
  parseDefault,
  uniqueConstraintClause,
  getFkColumnNames,
} from "./shared";

function oracleDeleteClause(constraint) {
  switch (String(constraint).toLowerCase()) {
    case "cascade":
      return "\nON DELETE CASCADE";
    case "set null":
      return "\nON DELETE SET NULL";
    default:
      return "";
  }
}

function tablesToOracleSQL(diagram) {
  return `${diagram.tables
    .map(
      (table) =>
        `${
          table.comment === "" ? "" : `/* ${table.comment} */\n`
        }CREATE TABLE "${table.name}" (\n${table.fields
          .map(
            (field) =>
              `${exportFieldComment(field.comment)}\t"${
                field.name
              }" ${field.type}${
                field.size !== undefined && field.size !== ""
                  ? "(" + field.size + ")"
                  : ""
              }${field.notNull ? " NOT NULL" : ""}${
                field.increment ? " GENERATED ALWAYS AS IDENTITY" : ""
              }${field.unique ? " UNIQUE" : ""}${
                field.default !== ""
                  ? ` DEFAULT ${parseDefault(field, diagram.database)}`
                  : ""
              }${
                field.check === "" ||
                !dbToTypes[diagram.database][field.type].hasCheck
                  ? ""
                  : ` CHECK(${field.check})`
              }`,
          )
          .join(",\n")}${
          table.fields.filter((f) => f.primary).length > 0
            ? `,\n\tPRIMARY KEY(${table.fields
                .filter((f) => f.primary)
                .map((f) => `"${f.name}"`)
                .join(", ")})`
            : ""
        }${uniqueConstraintClause(table, (s) => `"${s}"`)}\n);\n${`\n${table.indices
          .map(
            (i) =>
              `\nCREATE ${i.unique ? "UNIQUE " : ""}INDEX "${i.name}"\nON "${table.name}" (${i.fields
                .map((f) => `"${f}"`)
                .join(", ")});`,
          )
          .join("")}`}`,
    )
    .join("\n")}\n${diagram.references
    .map((r) => {
      const { name: startName, fields: startFields } = diagram.tables.find(
        (t) => t.id === r.startTableId,
      );
      const endTable = diagram.tables.find((t) => t.id === r.endTableId);
      const { name: endName } = endTable;
      const { startColumns, endColumns } = getFkColumnNames(
        r,
        { fields: startFields },
        endTable,
      );
      return `ALTER TABLE "${startName}"\nADD CONSTRAINT "${r.name}" FOREIGN KEY (${startColumns
        .map((c) => `"${c}"`)
        .join(", ")}) REFERENCES "${endName}" (${endColumns
        .map((c) => `"${c}"`)
        .join(", ")})${oracleDeleteClause(r.deleteConstraint)};`;
    })
    .join("\n")}`;
}

export function toOracleSQL(diagram) {
  return appendViews(tablesToOracleSQL(diagram), diagram);
}
