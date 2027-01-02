import { nanoid } from "nanoid";
import { Cardinality, Constraint, DB } from "../../data/constants";
import { dbToTypes } from "../../data/datatypes";
import { findReferencedTable, referencedFieldNames } from "./shared";

const affinity = {
  [DB.ORACLESQL]: new Proxy(
    {
      INT: "INTEGER",
      NUMERIC: "NUMBER",
      DECIMAL: "NUMBER",
      CHARACTER: "CHAR",
    },
    { get: (target, prop) => (prop in target ? target[prop] : "BLOB") },
  ),
  [DB.GENERIC]: new Proxy(
    {
      INTEGER: "INT",
      MEDIUMINT: "INTEGER",
    },
    { get: (target, prop) => (prop in target ? target[prop] : "BLOB") },
  ),
};

export function fromOracleSQL(
  ast,
  diagramDb = DB.GENERIC,
  existingTables = [],
) {
  const tables = [];
  const relationships = [];
  const enums = [];

  const parseSingleStatement = (e) => {
    if (e.operation === "create") {
      if (e.object === "table") {
        const table = {};
        table.name = e.name.name;
        table.comment = "";
        table.color = "#175e7a";
        table.fields = [];
        table.indices = [];
        table.uniqueConstraints = [];
        table.id = nanoid();
        const foreignKeys = [];
        e.table.relational_properties.forEach((d) => {
          if (d.resource === "column") {
            const field = {};
            field.id = nanoid();
            field.name = d.name;

            let type = d.type.type.toUpperCase();
            if (!dbToTypes[diagramDb][type]) {
              type = affinity[diagramDb][type];
            }
            field.type = type;

            if (d.type.scale && d.type.precision) {
              field.size = d.type.precision + "," + d.type.scale;
            } else if (d.type.size || d.type.precision) {
              field.size = d.type.size || d.type.precision;
            }

            field.comment = "";
            field.check = "";
            field.default = "";
            field.unique = false;
            field.increment = false;
            field.notNull = false;
            field.primary = false;

            for (const c of d.constraints) {
              if (c.constraint?.primary_key === "primary key")
                field.primary = true;
              if (c.constraint?.not_null === "not null") field.notNull = true;
              if (c.constraint?.unique === "unique") field.unique = true;

              const reference =
                c.reference ??
                (c.constraint?.type === "reference" ? c.constraint : undefined);
              if (reference) {
                foreignKeys.push({
                  name: c.name,
                  columns: [d.name],
                  reference,
                });
              }
            }

            if (d.identity) {
              field.increment = true;
            }

            // TODO: reconstruct default when implemented in parser
            if (d.default) {
              field.default = JSON.stringify(d.default.expr);
            }

            table.fields.push(field);
          } else if (d.resource === "constraint") {
            if (
              d.constraint?.unique === "unique" &&
              Array.isArray(d.constraint.columns)
            ) {
              const fields = d.constraint.columns;
              const name =
                d.name && Boolean(d.name.trim())
                  ? d.name
                  : `${table.name}_unique_${table.uniqueConstraints.length}`;
              table.uniqueConstraints.push({ name, fields });
              table.uniqueConstraints.forEach((u, j) => {
                u.id = j;
              });
              return;
            }

            if (d.constraint?.reference) {
              foreignKeys.push({
                name: d.name,
                columns: d.constraint.columns,
                reference: d.constraint.reference,
              });
            }
          }
        });
        // Resolve self-references only after all of the table's fields exist.
        foreignKeys.forEach(({ name, columns, reference }) => {
          const relationship = {};
          const startFieldNames = columns;
          const startFieldName = startFieldNames[0];
          const endTableName = reference.object.name;

          const endTable = findReferencedTable(
            tables,
            table,
            endTableName,
            existingTables,
          );
          if (!endTable) return;
          const endFieldNames = referencedFieldNames(
            reference.columns,
            endTable,
            (column) => column,
          );
          if (endFieldNames.length !== startFieldNames.length) return;

          const fieldPairs = [];
          for (let i = 0; i < startFieldNames.length; i++) {
            const sf = table.fields.find((f) => f.name === startFieldNames[i]);
            const ef = endTable.fields.find((f) => f.name === endFieldNames[i]);
            if (!sf || !ef) break;
            fieldPairs.push({ startFieldId: sf.id, endFieldId: ef.id });
          }
          if (fieldPairs.length !== startFieldNames.length) return;

          const startField = table.fields.find(
            (f) => f.name === startFieldName,
          );

          relationship.id = nanoid();
          relationship.startTableId = table.id;
          relationship.startFieldId = fieldPairs[0].startFieldId;
          relationship.endTableId = endTable.id;
          relationship.endFieldId = fieldPairs[0].endFieldId;
          relationship.fields = fieldPairs;
          relationship.updateConstraint = Constraint.NONE;
          relationship.name =
            name && Boolean(name.trim())
              ? name
              : `fk_${table.name}_${startFieldName}_${endTableName}`;
          relationship.deleteConstraint =
            reference.on_delete && Boolean(reference.on_delete.trim())
              ? reference.on_delete[0].toUpperCase() +
                reference.on_delete.substring(1)
              : Constraint.NONE;

          if (startField.unique) {
            relationship.cardinality = Cardinality.ONE_TO_ONE;
          } else {
            relationship.cardinality = Cardinality.MANY_TO_ONE;
          }

          relationships.push(relationship);
        });
        tables.push(table);
      }
    }
  };

  ast.forEach((e) => parseSingleStatement(e));

  return { tables, relationships, enums };
}
