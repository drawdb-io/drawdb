import { nanoid } from "nanoid";
import { Cardinality, Constraint, DB } from "../../data/constants";
import { databases } from "../../data/databases";
import { dbToTypes } from "../../data/datatypes";
import { buildSQLFromAST, findReferencedTable } from "./shared";
import { isPostgresTextType } from "../exportSQL/shared";

const affinity = {
  [DB.POSTGRES]: new Proxy(
    { INT: "INTEGER" },
    { get: (target, prop) => (prop in target ? target[prop] : "BLOB") },
  ),
  [DB.GENERIC]: new Proxy(
    {
      INTEGER: "INT",
      MEDIUMINT: "INTEGER",
      BIT: "BOOLEAN",
      "CHARACTER VARYING": "VARCHAR",
    },
    { get: (target, prop) => (prop in target ? target[prop] : "BLOB") },
  ),
};

export function fromPostgres(ast, diagramDb = DB.GENERIC, existingTables = []) {
  const tables = [];
  const relationships = [];
  const types = [];
  const enums = [];

  const parseSingleStatement = (e) => {
    if (e.type === "create") {
      if (e.keyword === "table") {
        const table = {};
        table.name = e.table[0].table;
        table.comment = "";
        table.color = "#175e7a";
        table.fields = [];
        table.indices = [];
        table.uniqueConstraints = [];
        table.id = nanoid();
        e.create_definitions.forEach((d) => {
          const field = {};
          if (d.resource === "column") {
            field.id = nanoid();
            field.name = d.column.column.expr.value;

            // integer[] comes as { dataType: "INTEGER", array }, text[] as "TEXT[]"
            let dataType = d.definition.dataType.replace(/(\[\])+$/, "");
            const isArray =
              dataType !== d.definition.dataType || Boolean(d.definition.array);
            // "timestamp with time zone" comes as TIMESTAMP with suffix WITH TIME ZONE
            if (
              d.definition.suffix?.join(" ").toUpperCase() === "WITH TIME ZONE"
            ) {
              if (dataType.toUpperCase() === "TIMESTAMP")
                dataType = "TIMESTAMPTZ";
              if (dataType.toUpperCase() === "TIME") dataType = "TIMETZ";
            }

            let type = types.find((t) =>
              new RegExp(`^(${t.name}|"${t.name}")$`).test(dataType),
            )?.name;
            type ??= enums.find((t) =>
              new RegExp(`^(${t.name}|"${t.name}")$`).test(dataType),
            )?.name;

            type ??= dbToTypes[diagramDb][dataType.toUpperCase()].type;
            type ??= affinity[diagramDb][dataType.toUpperCase()];

            field.type = type;
            if (isArray && databases[diagramDb].hasArrays) field.isArray = true;

            if (d.definition.expr && d.definition.expr.type === "expr_list") {
              field.values = d.definition.expr.value.map((v) => v.value);
            }
            field.comment = d.comment ? d.comment.value.value : "";
            field.unique = false;
            if (d.unique) field.unique = true;
            field.increment = false;
            if (d.auto_increment) field.increment = true;
            field.notNull = false;
            if (d.nullable) field.notNull = true;
            field.primary = false;
            if (d.primary_key) field.primary = true;
            field.default = "";
            if (d.default_val) {
              let defaultValue = "";
              if (d.default_val.value.type === "function") {
                defaultValue = d.default_val.value.name.name[0].value;
                if (d.default_val.value.args) {
                  defaultValue +=
                    "(" +
                    d.default_val.value.args.value
                      .map((v) => {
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
              } else if (d.default_val.value.type === "null") {
                defaultValue = "NULL";
              } else if (d.default_val.value.type === "cast") {
                const castExpr = d.default_val.value.expr;
                if (castExpr?.type === "single_quote_string") {
                  defaultValue =
                    castExpr.value === ""
                      ? isPostgresTextType(field, diagramDb)
                        ? "''"
                        : ""
                      : castExpr.value.replace(/''/g, "'");
                } else {
                  defaultValue = castExpr.value;
                }
              } else if (d.default_val.value.type === "array") {
                defaultValue = `ARRAY[${d.default_val.value.expr_list.value
                  .map((v) => v.value ?? v.expr.value)
                  .join(", ")}]`;
              } else if (d.default_val.value.type === "single_quote_string") {
                defaultValue =
                  d.default_val.value.value === ""
                    ? isPostgresTextType(field, diagramDb)
                      ? "''"
                      : ""
                    : d.default_val.value.value.replace(/''/g, "'");
              } else {
                defaultValue = d.default_val.value.value.toString();
              }
              field.default = defaultValue;
            }
            if (d.definition["length"]) {
              if (d.definition.scale) {
                field.size = d.definition["length"] + "," + d.definition.scale;
              } else {
                field.size = d.definition["length"];
              }
            }
            field.check = "";
            if (d.check) {
              field.check = buildSQLFromAST(d.check.definition[0], DB.POSTGRES);
            }

            table.fields.push(field);
          } else if (d.resource === "constraint") {
            if (d.constraint_type === "primary key") {
              d.definition.forEach((c) => {
                table.fields.forEach((f) => {
                  if (f.name === c.column.expr.value && !f.primary) {
                    f.primary = true;
                  }
                });
              });
            } else if (d.constraint_type.toLowerCase() === "foreign key") {
              const relationship = {};
              const startTableId = table.id;
              const startTableName = e.table[0].table;
              const startFieldNames = d.definition.map(
                (c) => c.column.expr.value,
              );
              const endTableName = d.reference_definition.table[0].table;
              const endFieldNames = d.reference_definition.definition.map(
                (c) => c.column.expr.value,
              );
              const startFieldName = startFieldNames[0];

              const endTable = findReferencedTable(
                tables,
                table,
                endTableName,
                existingTables,
              );
              if (!endTable) return;

              const fieldPairs = [];
              for (let i = 0; i < startFieldNames.length; i++) {
                const sf = table.fields.find(
                  (f) => f.name === startFieldNames[i],
                );
                const ef = endTable.fields.find(
                  (f) => f.name === endFieldNames[i],
                );
                if (!sf || !ef) break;
                fieldPairs.push({ startFieldId: sf.id, endFieldId: ef.id });
              }
              if (fieldPairs.length !== startFieldNames.length) return;

              const startField = table.fields.find(
                (f) => f.name === startFieldName,
              );

              relationship.name = `fk_${startTableName}_${startFieldName}_${endTableName}`;
              relationship.startTableId = startTableId;
              relationship.endTableId = endTable.id;
              relationship.fields = fieldPairs;
              relationship.endFieldId = fieldPairs[0].endFieldId;
              relationship.startFieldId = fieldPairs[0].startFieldId;
              relationship.id = nanoid();

              let updateConstraint = Constraint.NONE;
              let deleteConstraint = Constraint.NONE;
              d.reference_definition.on_action.forEach((c) => {
                if (c.type === "on update") {
                  updateConstraint = c.value.value;
                  updateConstraint =
                    updateConstraint[0].toUpperCase() +
                    updateConstraint.substring(1);
                } else if (c.type === "on delete") {
                  deleteConstraint = c.value.value;
                  deleteConstraint =
                    deleteConstraint[0].toUpperCase() +
                    deleteConstraint.substring(1);
                }
              });

              relationship.updateConstraint = updateConstraint;
              relationship.deleteConstraint = deleteConstraint;
              if (startField.unique) {
                relationship.cardinality = Cardinality.ONE_TO_ONE;
              } else {
                relationship.cardinality = Cardinality.MANY_TO_ONE;
              }
              relationships.push(relationship);
            } else if (
              d.constraint_type &&
              d.constraint_type.toLowerCase().includes("unique")
            ) {
              const fields = d.definition.map(
                (c) => c.column?.expr?.value ?? c.column,
              );
              const name =
                d.constraint ||
                d.index ||
                `${table.name}_unique_${table.uniqueConstraints.length}`;
              table.uniqueConstraints.push({ name, fields });
              table.uniqueConstraints.forEach((u, j) => {
                u.id = j;
              });
            }
          }

          if (d.reference_definition) {
            const relationship = {};
            const startTableName = table.name;
            const startFieldName = field.name;
            const endTableName = d.reference_definition.table[0].table;
            const endFieldName =
              d.reference_definition.definition[0].column.expr.value;
            let updateConstraint = Constraint.NONE;
            let deleteConstraint = Constraint.NONE;
            d.reference_definition.on_action.forEach((c) => {
              if (c.type === "on update") {
                updateConstraint = c.value.value;
                updateConstraint =
                  updateConstraint[0].toUpperCase() +
                  updateConstraint.substring(1);
              } else if (c.type === "on delete") {
                deleteConstraint = c.value.value;
                deleteConstraint =
                  deleteConstraint[0].toUpperCase() +
                  deleteConstraint.substring(1);
              }
            });

            const endTable = findReferencedTable(
              tables,
              table,
              endTableName,
              existingTables,
            );
            if (!endTable) return;

            const endField = endTable.fields.find(
              (f) => f.name === endFieldName,
            );
            if (!endField) return;

            const startField = table.fields.find(
              (f) => f.name === startFieldName,
            );
            if (!startField) return;

            relationship.name = `fk_${startTableName}_${startFieldName}_${endTableName}`;
            relationship.startTableId = table.id;
            relationship.startFieldId = startField.id;
            relationship.endTableId = endTable.id;
            relationship.endFieldId = endField.id;
            relationship.updateConstraint = updateConstraint;
            relationship.deleteConstraint = deleteConstraint;
            relationship.id = nanoid();

            if (startField.unique) {
              relationship.cardinality = Cardinality.ONE_TO_ONE;
            } else {
              relationship.cardinality = Cardinality.MANY_TO_ONE;
            }

            relationships.push(relationship);
          }
        });
        tables.push(table);
      } else if (e.keyword === "index") {
        const index = {
          name: e.index,
          unique: e.index_type === "unique",
          fields: e.index_columns.map((f) => f.column.expr.value),
        };

        const table = tables.find((t) => t.name === e.table.table);

        if (table) {
          table.indices.push(index);
          table.indices.forEach((i, j) => {
            i.id = j;
          });
        }
      } else if (e.keyword === "type") {
        if (e.resource === "enum") {
          const newEnum = {
            name: e.name.name,
            values: e.create_definitions.value.map((x) => x.value),
            id: nanoid(),
          };
          enums.push(newEnum);
        } else if (Array.isArray(e.create_definitions)) {
          const type = {
            name: e.name.name,
            fields: [],
          };
          e.create_definitions.forEach((d) => {
            const field = {};
            if (d.resource === "column") {
              field.name = d.column.column.expr.value;

              let type = d.definition.dataType;
              if (!dbToTypes[diagramDb][type]) {
                type = affinity[diagramDb][type];
              }
              field.type = type;
            }
            if (d.definition["length"]) {
              if (d.definition.scale) {
                field.size = d.definition["length"] + "," + d.definition.scale;
              } else {
                field.size = d.definition["length"];
              }
            }

            type.fields.push(field);
          });
          types.push(type);
        }
      }
    } else if (e.type === "alter") {
      if (Array.isArray(e.expr)) {
        e.expr.forEach((expr) => {
          if (
            expr.action === "add" &&
            expr.create_definitions.constraint_type.toLowerCase() ===
              "foreign key"
          ) {
            const relationship = {};
            const startTableName = e.table[0].table;
            const startFieldNames = expr.create_definitions.definition.map(
              (c) => c.column.expr.value,
            );
            const endTableName =
              expr.create_definitions.reference_definition.table[0].table;
            const endFieldNames =
              expr.create_definitions.reference_definition.definition.map(
                (c) => c.column.expr.value,
              );
            const startFieldName = startFieldNames[0];
            let updateConstraint = Constraint.NONE;
            let deleteConstraint = Constraint.NONE;
            expr.create_definitions.reference_definition.on_action.forEach(
              (c) => {
                if (c.type === "on update") {
                  updateConstraint = c.value.value;
                  updateConstraint =
                    updateConstraint[0].toUpperCase() +
                    updateConstraint.substring(1);
                } else if (c.type === "on delete") {
                  deleteConstraint = c.value.value;
                  deleteConstraint =
                    deleteConstraint[0].toUpperCase() +
                    deleteConstraint.substring(1);
                }
              },
            );

            const startTable = tables.find((t) => t.name === startTableName);
            if (!startTable) return;

            const endTable = findReferencedTable(
              tables,
              null,
              endTableName,
              existingTables,
            );
            if (!endTable) return;

            const fieldPairs = [];
            for (let i = 0; i < startFieldNames.length; i++) {
              const sf = startTable.fields.find(
                (f) => f.name === startFieldNames[i],
              );
              const ef = endTable.fields.find(
                (f) => f.name === endFieldNames[i],
              );
              if (!sf || !ef) break;
              fieldPairs.push({ startFieldId: sf.id, endFieldId: ef.id });
            }
            if (fieldPairs.length !== startFieldNames.length) return;

            const startField = startTable.fields.find(
              (f) => f.name === startFieldName,
            );

            relationship.name = `fk_${startTableName}_${startFieldName}_${endTableName}`;
            relationship.startTableId = startTable.id;
            relationship.startFieldId = fieldPairs[0].startFieldId;
            relationship.endTableId = endTable.id;
            relationship.endFieldId = fieldPairs[0].endFieldId;
            relationship.fields = fieldPairs;
            relationship.updateConstraint = updateConstraint;
            relationship.deleteConstraint = deleteConstraint;
            relationship.cardinality = Cardinality.ONE_TO_ONE;
            relationship.id = nanoid();

            if (startField.unique) {
              relationship.cardinality = Cardinality.ONE_TO_ONE;
            } else {
              relationship.cardinality = Cardinality.MANY_TO_ONE;
            }

            relationships.push(relationship);
          }
        });
      }
    } else if (e.type === "comment") {
      if (e.target.type === "table") {
        const table = tables.find((t) => t.name === e.target?.name?.table);
        if (table) {
          table.comment = e.expr.expr.value;
        }
      } else if (e.target.type === "column") {
        const table = tables.find((t) => t.name === e.target?.name?.table);
        if (table) {
          const field = table.fields.find(
            (f) => f.name === e.target?.name?.column?.expr?.value,
          );
          if (field) {
            field.comment = e.expr.expr.value;
          }
        }
      }
    }
  };

  if (Array.isArray(ast)) {
    ast.forEach((e) => parseSingleStatement(e));
  } else {
    parseSingleStatement(ast);
  }

  return { tables, relationships, types, enums };
}
