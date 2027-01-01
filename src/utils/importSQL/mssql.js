import { nanoid } from "nanoid";
import { Cardinality, DB } from "../../data/constants";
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
  [DB.MSSQL]: new Proxy(
    { INT: "INTEGER" },
    { get: (target, prop) => (prop in target ? target[prop] : "TEXT") },
  ),
  [DB.GENERIC]: new Proxy(
    {
      INTEGER: "INT",
      TINYINT: "SMALLINT",
      MEDIUMINT: "INTEGER",
      BIT: "BOOLEAN",
      DATETIME2: "DATETIME",
      MONEY: "NUMERIC",
      SMALLMONEY: "NUMERIC",
      NCHAR: "CHAR",
      NVARCHAR: "VARCHAR",
      NTEXT: "TEXT",
      IMAGE: "BLOB",
      XML: "BLOB",
      DATETIMEOFFSET: "TEXT",
      SQL_VARIANT: "TEXT",
      UNIQUEIDENTIFIER: "UUID",
      SMALLDATETIME: "DATETIME",
      CURSOR: "BLOB",
    },
    { get: (target, prop) => (prop in target ? target[prop] : "TEXT") },
  ),
};

export function fromMSSQL(ast, diagramDb = DB.GENERIC, existingTables = []) {
  const tables = [];
  const relationships = [];

  const parseColumn = (d) => {
    const field = {};
    field.id = nanoid();
    field.name = d.column.column;

    let type = d.definition?.dataType?.toUpperCase();
    if (!dbToTypes[diagramDb][type]) {
      type = affinity[diagramDb][type];
    }
    field.type = type;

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
      } else if (d.default_val.value.value !== undefined) {
        defaultValue = d.default_val.value.value.toString();
      } else {
        defaultValue = exprToSQL(d.default_val.value, DB.MSSQL);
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
      field.check = buildSQLFromAST(d.check.definition[0], DB.MSSQL);
    }
    return field;
  };

  const addForeignKey = (table, d) => {
    const relationship = {};
    const startFieldNames = d.definition.map((c) => c.column);
    const endTableName = d.reference_definition.table[0].table;
    const startFieldName = startFieldNames[0];

    const endTable = findReferencedTable(
      tables,
      table,
      endTableName,
      existingTables,
    );
    if (!endTable) return;
    const endFieldNames = referencedFieldNames(
      d.reference_definition.definition,
      endTable,
      (c) => c.column,
    );

    // Resolve every column pair (composite FKs carry more than one).
    const fieldPairs = [];
    for (let i = 0; i < startFieldNames.length; i++) {
      const sf = table.fields.find((f) => f.name === startFieldNames[i]);
      const ef = endTable.fields.find((f) => f.name === endFieldNames[i]);
      if (!sf || !ef) break;
      fieldPairs.push({ startFieldId: sf.id, endFieldId: ef.id });
    }
    if (fieldPairs.length !== startFieldNames.length) return;
    const startField = table.fields.find((f) => f.name === startFieldName);

    relationship.name = `fk_${table.name}_${startFieldName}_${endTableName}`;
    relationship.startTableId = table.id;
    relationship.endTableId = endTable.id;
    relationship.fields = fieldPairs;
    relationship.endFieldId = fieldPairs[0].endFieldId;
    relationship.startFieldId = fieldPairs[0].startFieldId;
    relationship.id = nanoid();

    let updateConstraint = "No action";
    let deleteConstraint = "No action";
    d.reference_definition.on_action.forEach((c) => {
      if (c.type === "on update") {
        updateConstraint = c.value.value;
        updateConstraint =
          updateConstraint[0].toUpperCase() + updateConstraint.substring(1);
      } else if (c.type === "on delete") {
        deleteConstraint = c.value.value;
        deleteConstraint =
          deleteConstraint[0].toUpperCase() + deleteConstraint.substring(1);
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
  };

  const addConstraint = (table, d) => {
    const constraintType = d.constraint_type?.toLowerCase() ?? "";
    if (constraintType === "primary key") {
      d.definition.forEach((c) => {
        table.fields.forEach((f) => {
          if (f.name === c.column && !f.primary) {
            f.primary = true;
          }
        });
      });
    } else if (constraintType === "foreign key") {
      addForeignKey(table, d);
    } else if (constraintType.includes("unique")) {
      const fields = d.definition.map((c) => c.column);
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
    table.fields.push(parseColumn(d));
    if (d.reference_definition) {
      addForeignKey(table, {
        definition: [d.column],
        reference_definition: d.reference_definition,
      });
    }
  };

  const addIndex = (table, d) => {
    if (d.keyword !== "key" && d.keyword !== "index") return;
    table.indices.push({
      id: table.indices.length,
      name: d.index || `${table.name}_index_${table.indices.length}`,
      unique: false,
      fields: d.definition.map((c) => c.column),
    });
  };

  const alterTable = (table, expr) => {
    if (expr.resource === "column" && expr.action === "add") {
      if (!table.fields.some((f) => f.name === expr.column.column)) {
        addColumn(table, expr);
      }
    } else if (
      expr.resource === "column" &&
      (expr.action === "modify" || expr.action === "change") &&
      expr.definition
    ) {
      const oldName = (expr.old_column ?? expr.column).column;
      const i = table.fields.findIndex((f) => f.name === oldName);
      if (i === -1) return;
      const previous = table.fields[i];
      const field = parseColumn(expr);
      table.fields[i] = {
        ...field,
        id: previous.id,
        primary: previous.primary || field.primary,
        unique: previous.unique || field.unique,
      };
    } else if (expr.resource === "index" && expr.action === "add") {
      addIndex(table, expr);
    } else if (
      expr.action === "add" &&
      expr.create_definitions?.resource === "constraint"
    ) {
      addConstraint(table, expr.create_definitions);
    }
  };

  const parseSingleStatement = (e) => {
    if (e.type === "create") {
      if (e.keyword === "table") {
        const table = {};
        table.name = tableName(e.table[0]);
        table.comment = "";
        table.color = "#175e7a";
        table.fields = Array.isArray(e.create_definitions)
          ? []
          : copiedFields(e, tables, existingTables, (c) => c.column);
        table.indices = [];
        table.uniqueConstraints = [];
        table.id = nanoid();
        e.create_definitions?.forEach((d) => {
          if (d.resource === "column") {
            addColumn(table, d);
          } else if (d.resource === "constraint") {
            addConstraint(table, d);
          } else if (d.resource === "index") {
            addIndex(table, d);
          }
        });

        tables.push(table);
      } else if (e.keyword === "index") {
        const index = {
          name: e.index,
          unique: e.index_type === "unique",
          fields: e.index_columns.map((f) => f.column),
        };

        const table = tables.find((t) => t.name === e.table.table);

        if (table && index.fields.every(Boolean)) {
          table.indices.push(index);
          table.indices.forEach((i, j) => {
            i.id = j;
          });
        }
      }
    } else if (e.type === "alter" && Array.isArray(e.expr)) {
      const table = tables.find((t) => t.name === e.table?.[0]?.table);
      if (!table) return;
      e.expr.forEach((expr) => alterTable(table, expr));
    }
  };

  if (ast.go_next) {
    let x = { ...ast };
    let done = false;
    while (!done) {
      parseSingleStatement(x.ast);
      done = Array.isArray(x.go_next) && x.go_next.length === 0;
      x = { ...x.go_next };
    }
  } else if (Array.isArray(ast)) {
    ast.forEach((e) => {
      parseSingleStatement(e);
    });
  } else if (typeof ast === "object") {
    parseSingleStatement(ast);
  }

  return { tables, relationships };
}
