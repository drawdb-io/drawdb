import { appendViews } from "../views";
import {
  exportFieldComment,
  getInlineFK,
  parseDefault,
  quoteSQLiteIdentifier,
  uniqueConstraintClause,
} from "./shared";

import { dbToTypes } from "../../data/datatypes";

function tablesToSqlite(diagram) {
  return diagram.tables
    .map((table) => {
      const inlineFK = getInlineFK(table, diagram);
      return `${
        table.comment === "" ? "" : `/* ${table.comment} */\n`
      }CREATE TABLE IF NOT EXISTS ${quoteSQLiteIdentifier(table.name)} (\n${table.fields
        .map(
          (field) =>
            `${exportFieldComment(field.comment)}\t${quoteSQLiteIdentifier(field.name)} ${field.type}${field.notNull ? " NOT NULL" : ""}${
              field.unique ? " UNIQUE" : ""
            }${field.default !== "" ? ` DEFAULT ${parseDefault(field, diagram.database)}` : ""}${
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
              .map((f) => quoteSQLiteIdentifier(f.name))
              .join(", ")})`
          : ""
      }${inlineFK !== "" ? ",\n" : ""}${inlineFK}${uniqueConstraintClause(table, quoteSQLiteIdentifier)}\n);\n${table.indices
        .map(
          (i) =>
            `\nCREATE ${i.unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ${quoteSQLiteIdentifier(i.name)}\nON ${quoteSQLiteIdentifier(table.name)} (${i.fields
              .map(quoteSQLiteIdentifier)
              .join(", ")});`,
        )
        .join("\n")}`;
    })
    .join("\n");
}

export function toSqlite(diagram) {
  return appendViews(tablesToSqlite(diagram), diagram);
}
