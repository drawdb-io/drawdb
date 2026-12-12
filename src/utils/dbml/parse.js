import { Parser } from "@dbml/core";
import { Cardinality, Constraint } from "../../data/constants";
import { inlineEnumTypeName } from "./types";

const parser = new Parser();

const CONSTRAINT_BY_KEYWORD = {
  "no action": Constraint.NONE,
  restrict: Constraint.RESTRICT,
  cascade: Constraint.CASCADE,
  "set null": Constraint.SET_NULL,
  "set default": Constraint.SET_DEFAULT,
};

function baseTypeName(type) {
  const name = String(type?.type_name ?? "");
  if (type?.args == null) return name;

  const openingBracket = name.lastIndexOf("(");
  return openingBracket === -1 ? name : name.slice(0, openingBracket);
}

function fieldDefault(column) {
  const value = column.dbdefault?.value;
  return value === undefined || value === null ? "" : String(value);
}

function parseField(column, primaryKeyColumns) {
  return {
    name: column.name,
    type: baseTypeName(column.type).toUpperCase(),
    size: column.type?.args ?? "",
    default: fieldDefault(column),
    primary: !!column.pk || primaryKeyColumns.has(column.name),
    unique: !!column.unique,
    notNull: !!column.not_null,
    increment: !!column.increment,
    comment: column.note ?? "",
  };
}

function parseTable(table) {
  const compositeKey = table.indexes.find((index) => index.pk);
  const primaryKeyColumns = new Set(
    compositeKey?.columns.map((column) => column.value) ?? [],
  );

  return {
    name: table.name,
    comment: table.note ?? "",
    color: table.headerColor ?? null,
    fields: table.fields.map((field) => parseField(field, primaryKeyColumns)),
    indices: table.indexes
      .filter((index) => !index.pk)
      .map((index) => ({
        name: index.name ?? "",
        fields: index.columns.map((column) => column.value),
        unique: !!index.unique,
      })),
  };
}

function hasAllFields(table, fieldNames, predicate) {
  if (!table || !fieldNames.length) return false;
  return fieldNames.every((name) => {
    const field = table.fields.find((f) => f.name === name);
    return field && predicate(field);
  });
}

function resolveRefEndpoints(ref, tablesByName) {
  const [first, second] = ref.endpoints;
  // DBML >= 4 gives ranges ("0..*", "0..1", "1..*"...); drawDB only knows 1 / *.
  const side = (relation) => (String(relation).endsWith("*") ? "*" : "1");
  const s0 = side(first.relation);
  const s1 = side(second.relation);

  if (s0 === "*" && s1 === "1") {
    return { start: first, end: second, cardinality: Cardinality.MANY_TO_ONE };
  }
  if (s0 === "1" && s1 === "*") {
    return { start: second, end: first, cardinality: Cardinality.MANY_TO_ONE };
  }
  if (s0 !== "1" || s1 !== "1") {
    return null;
  }

  const firstTable = tablesByName?.get(first.tableName);
  const secondTable = tablesByName?.get(second.tableName);

  const firstAllPrimary = hasAllFields(
    firstTable,
    first.fieldNames,
    (f) => f.primary,
  );
  const secondAllPrimary = hasAllFields(
    secondTable,
    second.fieldNames,
    (f) => f.primary,
  );
  if (firstAllPrimary !== secondAllPrimary) {
    const [start, end] = firstAllPrimary ? [second, first] : [first, second];
    return { start, end, cardinality: Cardinality.ONE_TO_ONE };
  }

  const firstAllKey = hasAllFields(
    firstTable,
    first.fieldNames,
    (f) => f.primary || f.unique,
  );
  const secondAllKey = hasAllFields(
    secondTable,
    second.fieldNames,
    (f) => f.primary || f.unique,
  );
  if (firstAllKey !== secondAllKey) {
    const [start, end] = firstAllKey ? [second, first] : [first, second];
    return { start, end, cardinality: Cardinality.ONE_TO_ONE };
  }

  const fieldToken = second.fields?.[0]?.token;
  const inline =
    !!ref.token &&
    !!fieldToken &&
    ref.token.start.offset >= fieldToken.start.offset &&
    ref.token.end.offset <= fieldToken.end.offset;
  const [start, end] = inline ? [second, first] : [first, second];
  return { start, end, cardinality: Cardinality.ONE_TO_ONE };
}

function parseRef(ref, tablesByName) {
  const resolved = resolveRefEndpoints(ref, tablesByName);
  if (!resolved) return null;

  const { start, end, cardinality } = resolved;

  return {
    name:
      ref.name ||
      `fk_${start.tableName}_${start.fieldNames[0]}_${end.tableName}`,
    startTableName: start.tableName,
    startFieldNames: [...start.fieldNames],
    endTableName: end.tableName,
    endFieldNames: [...end.fieldNames],
    cardinality,
    deleteConstraint: constraintFor(ref.onDelete),
    updateConstraint: constraintFor(ref.onUpdate),
  };
}

function constraintFor(keyword) {
  return (
    CONSTRAINT_BY_KEYWORD[String(keyword).toLowerCase()] ?? Constraint.NONE
  );
}

function foldInlineEnums(tables, enums) {
  const enumsByName = new Map(enums.map((en) => [en.name.toUpperCase(), en]));
  const folded = new Set();

  for (const table of tables) {
    for (const field of table.fields) {
      const candidate = enumsByName.get(field.type);
      if (!candidate) continue;

      const expected = inlineEnumTypeName({
        name: field.name,
        values: candidate.values,
      });
      if (expected.toUpperCase() !== field.type) continue;

      field.type = "ENUM";
      field.values = [...candidate.values];
      folded.add(candidate.name);
    }
  }

  return enums.filter((en) => !folded.has(en.name));
}

export function parseDbml(src) {
  const ast = parser.parse(src, "dbmlv2");

  const tables = [];
  const relationships = [];
  const enums = [];

  const tablesByName = new Map();
  for (const schema of ast.schemas) {
    for (const table of schema.tables.map(parseTable)) {
      tables.push(table);
      tablesByName.set(table.name, table);
    }
  }

  for (const schema of ast.schemas) {
    relationships.push(
      ...schema.refs.map((ref) => parseRef(ref, tablesByName)).filter(Boolean),
    );
    enums.push(
      ...schema.enums.map((en) => ({
        name: en.name,
        values: en.values.map((value) => value.name),
      })),
    );
  }

  return {
    tables,
    relationships,
    enums: foldInlineEnums(tables, enums),
  };
}
