import { nanoid } from "nanoid";
import { Cardinality, Constraint, DB } from "../../data/constants";
import { databases } from "../../data/databases";
import { dbToTypes } from "../../data/datatypes";
import {
  buildSQLFromAST,
  copiedFields,
  exprToSQL,
  findReferencedTable,
  referencedFieldNames,
  tableName,
} from "./shared";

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

  const columnName = (c) => c.column?.expr?.value ?? c.column;

  const actionName = (action) => action[0].toUpperCase() + action.substring(1);

  const parseColumn = (d) => {
    const field = {};
    field.id = nanoid();
    field.name = d.column.column.expr.value;

    // integer[] comes as { dataType: "INTEGER", array }, text[] as "TEXT[]"
    const rawType = d.definition?.dataType ?? "";
    let dataType = rawType.replace(/(\[\])+$/, "");
    const isArray = dataType !== rawType || Boolean(d.definition?.array);
    // "timestamp with time zone" comes as TIMESTAMP with suffix WITH TIME ZONE
    if (d.definition?.suffix?.join(" ").toUpperCase() === "WITH TIME ZONE") {
      if (dataType.toUpperCase() === "TIMESTAMP") dataType = "TIMESTAMPTZ";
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

    if (d.definition?.expr && d.definition.expr.type === "expr_list") {
      field.values = d.definition.expr.value.map((v) => v.value);
    }
    field.comment = d.comment ? d.comment.value.value : "";
    field.unique = false;
    if (d.unique) field.unique = true;
    field.increment = false;
    if (d.auto_increment) field.increment = true;
    field.notNull = false;
    if (d.nullable?.type === "not null") field.notNull = true;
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
        defaultValue = d.default_val.value.expr.value;
      } else if (d.default_val.value.type === "array") {
        defaultValue = `ARRAY[${d.default_val.value.expr_list.value
          .map((v) => v.value ?? v.expr.value)
          .join(", ")}]`;
      } else if (d.default_val.value.value !== undefined) {
        defaultValue = d.default_val.value.value.toString();
      } else {
        defaultValue = exprToSQL(d.default_val.value, DB.POSTGRES);
      }
      field.default = defaultValue;
    }
    if (d.definition?.["length"]) {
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
    return field;
  };

  const addForeignKey = (table, startFieldNames, referenceDefinition) => {
    const endTableName = referenceDefinition.table[0].table;
    const startFieldName = startFieldNames[0];

    const endTable = findReferencedTable(
      tables,
      table,
      endTableName,
      existingTables,
    );
    if (!endTable) return;
    const endFieldNames = referencedFieldNames(
      referenceDefinition.definition,
      endTable,
      columnName,
    );

    const fieldPairs = [];
    for (let i = 0; i < startFieldNames.length; i++) {
      const sf = table.fields.find((f) => f.name === startFieldNames[i]);
      const ef = endTable.fields.find((f) => f.name === endFieldNames[i]);
      if (!sf || !ef) break;
      fieldPairs.push({ startFieldId: sf.id, endFieldId: ef.id });
    }
    if (fieldPairs.length !== startFieldNames.length) return;

    const startField = table.fields.find((f) => f.name === startFieldName);

    let updateConstraint = Constraint.NONE;
    let deleteConstraint = Constraint.NONE;
    referenceDefinition.on_action.forEach((c) => {
      if (c.type === "on update") {
        updateConstraint = actionName(c.value.value);
      } else if (c.type === "on delete") {
        deleteConstraint = actionName(c.value.value);
      }
    });

    const relationship = {
      name: `fk_${table.name}_${startFieldName}_${endTableName}`,
      startTableId: table.id,
      endTableId: endTable.id,
      fields: fieldPairs,
      endFieldId: fieldPairs[0].endFieldId,
      startFieldId: fieldPairs[0].startFieldId,
      id: nanoid(),
      updateConstraint,
      deleteConstraint,
      cardinality: startField.unique
        ? Cardinality.ONE_TO_ONE
        : Cardinality.MANY_TO_ONE,
    };
    relationships.push(relationship);
  };

  const addConstraint = (table, d) => {
    const constraintType = d.constraint_type?.toLowerCase() ?? "";
    if (constraintType === "primary key") {
      d.definition.forEach((c) => {
        table.fields.forEach((f) => {
          if (f.name === columnName(c) && !f.primary) {
            f.primary = true;
          }
        });
      });
    } else if (constraintType === "foreign key") {
      addForeignKey(
        table,
        d.definition.map(columnName),
        d.reference_definition,
      );
    } else if (constraintType.includes("unique")) {
      const fields = d.definition.map(columnName);
      const name =
        d.constraint ||
        d.index ||
        `${table.name}_unique_${table.uniqueConstraints.length}`;
      table.uniqueConstraints.push({ name, fields });
      table.uniqueConstraints.forEach((u, j) => {
        u.id = j;
      });
    }
  };

  const addColumn = (table, d) => {
    const field = parseColumn(d);
    table.fields.push(field);
    if (d.reference_definition) {
      addForeignKey(table, [field.name], d.reference_definition);
    }
  };

  const parseSingleStatement = (e) => {
    if (e.type === "create") {
      if (e.keyword === "table") {
        if (e.partition_of) return;
        const table = {};
        table.name = tableName(e.table[0]);
        table.comment = "";
        table.color = "#175e7a";
        table.fields = Array.isArray(e.create_definitions)
          ? []
          : copiedFields(e, tables, existingTables, columnName);
        table.indices = [];
        table.uniqueConstraints = [];
        table.id = nanoid();
        e.create_definitions?.forEach((d) => {
          if (d.resource === "column") {
            addColumn(table, d);
          } else if (d.resource === "constraint") {
            addConstraint(table, d);
          }
        });
        tables.push(table);
      } else if (e.keyword === "index") {
        // An index on an expression (lower(email)) has no field to point at;
        // skip it rather than fail the whole import.
        if (e.index_columns.some((f) => !f.column?.expr)) return;

        const index = {
          name: e.index,
          unique: e.index_type === "unique",
          fields: e.index_columns.map((f) =>
            f.type === "column_ref" ? columnName(f) : undefined,
          ),
        };

        const table = tables.find((t) => t.name === e.table.table);

        if (table && index.fields.every(Boolean)) {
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
            comment: "",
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
    } else if (e.type === "alter" && Array.isArray(e.expr)) {
      const table = tables.find((t) => t.name === e.table?.[0]?.table);
      if (!table) return;
      e.expr.forEach((expr) => {
        if (expr.action !== "add") return;
        if (expr.resource === "column") {
          if (!table.fields.some((f) => f.name === columnName(expr.column))) {
            addColumn(table, expr);
          }
        } else if (expr.create_definitions?.resource === "constraint") {
          addConstraint(table, expr.create_definitions);
        }
      });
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
