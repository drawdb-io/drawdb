import { useMemo, useState } from "react";
import { Action, ObjectType } from "../../../data/constants";
import { Input, Button, Popover, Select } from "@douyinfe/semi-ui";
import { IconMore, IconKeyStroked } from "@douyinfe/semi-icons";
import {
  useEnums,
  useDiagram,
  useTypes,
  useUndoRedo,
  useLayout,
} from "../../../hooks";
import { useTranslation } from "react-i18next";
import { dbToTypes } from "../../../data/datatypes";
import { DragHandle } from "../../SortableList/DragHandle";
import FieldDetails from "./FieldDetails";
import { getCustomTypesForDb, resolveType } from "../../../utils/customTypes";

// Indices and unique constraints refer to fields by name. Rename the entries
// of a renamed field, unless another field has the old or the new name, since
// the entries could then belong to that field.
function renameInIndices(table, fid, oldName, newName) {
  const nameTaken = table.fields.some(
    (f) => f.id !== fid && (f.name === oldName || f.name === newName),
  );
  if (nameTaken) return null;

  const undo = {};
  const redo = {};
  ["indices", "uniqueConstraints"].forEach((key) => {
    const entries = table[key] ?? [];
    if (!entries.some((e) => e.fields.includes(oldName))) return;
    undo[key] = entries;
    redo[key] = entries.map((e) => ({
      ...e,
      fields: e.fields.map((f) => (f === oldName ? newName : f)),
    }));
  });
  return Object.keys(redo).length > 0 ? { undo, redo } : null;
}

export default function TableField({ data, tid, index, inherited }) {
  const { updateField, updateTable } = useDiagram();
  const { types } = useTypes();
  const { enums } = useEnums();
  const { layout } = useLayout();
  const { tables, database } = useDiagram();
  const { t } = useTranslation();
  const { setUndoStack, setRedoStack } = useUndoRedo();
  const [editField, setEditField] = useState({});
  const table = useMemo(() => tables.find((t) => t.id === tid), [tables, tid]);

  return (
    <div className="hover-1 my-2 flex gap-2 items-center">
      <DragHandle readOnly={layout.readOnly} id={data.id} />

      <div className="min-w-20 flex-1/3">
        <Input
          value={data.name}
          id={`scroll_table_${tid}_input_${index}`}
          validateStatus={
            data.name.trim() === "" || inherited ? "error" : "default"
          }
          readonly={layout.readOnly}
          placeholder={t("name")}
          onChange={(value) => updateField(tid, data.id, { name: value })}
          onFocus={(e) => setEditField({ name: e.target.value })}
          onBlur={(e) => {
            if (e.target.value === editField.name) return;
            const indices = renameInIndices(
              table,
              data.id,
              editField.name,
              e.target.value,
            );
            if (indices) updateTable(tid, indices.redo);
            setUndoStack((prev) => [
              ...prev,
              {
                action: Action.EDIT,
                element: ObjectType.TABLE,
                component: "field",
                tid: tid,
                fid: data.id,
                undo: editField,
                redo: { name: e.target.value },
                tableUndo: indices?.undo,
                tableRedo: indices?.redo,
                message: t("edit_table", {
                  tableName: table.name,
                  extra: "[field]",
                }),
              },
            ]);
            setRedoStack([]);
          }}
        />
      </div>

      <div className="min-w-24 flex-1/3">
        <Select
          className="w-full"
          optionList={[
            ...Object.keys(dbToTypes[database]).map((value) => ({
              label: value,
              value,
            })),
            ...Object.keys(getCustomTypesForDb(database)).map((value) => ({
              label: value,
              value,
            })),
            ...types.map((type) => ({
              label: type.name.toUpperCase(),
              value: type.name.toUpperCase(),
            })),
            ...enums.map((type) => ({
              label: type.name.toUpperCase(),
              value: type.name.toUpperCase(),
            })),
          ]}
          filter
          value={data.type}
          validateStatus={data.type === "" ? "error" : "default"}
          placeholder={t("type")}
          onChange={(value) => {
            if (layout.readOnly) return;

            if (value === data.type) return;
            setUndoStack((prev) => [
              ...prev,
              {
                action: Action.EDIT,
                element: ObjectType.TABLE,
                component: "field",
                tid: tid,
                fid: data.id,
                undo: { type: data.type },
                redo: { type: value },
                message: t("edit_table", {
                  tableName: table.name,
                  extra: "[field]",
                }),
              },
            ]);
            setRedoStack([]);
            const typeInfo = resolveType(database, value);
            const incr = data.increment && !!typeInfo.canIncrement;

            if (value === "ENUM" || value === "SET") {
              updateField(tid, data.id, {
                type: value,
                default: "",
                values: data.values ? [...data.values] : [],
                increment: incr,
              });
            } else if (typeInfo.isSized || typeInfo.hasPrecision) {
              updateField(tid, data.id, {
                type: value,
                size: typeInfo.defaultSize,
                increment: incr,
              });
            } else if (!typeInfo.hasDefault || incr) {
              updateField(tid, data.id, {
                type: value,
                increment: incr,
                default: "",
                size: "",
                values: [],
              });
            } else if (typeInfo.hasCheck) {
              updateField(tid, data.id, {
                type: value,
                check: "",
                increment: incr,
              });
            } else {
              updateField(tid, data.id, {
                type: value,
                increment: incr,
                size: "",
                values: [],
              });
            }
          }}
        />
      </div>

      <div>
        <Button
          title={t("nullable")}
          type={data.notNull ? "tertiary" : "primary"}
          theme={data.notNull ? "light" : "solid"}
          onClick={() => {
            if (layout.readOnly) return;

            setUndoStack((prev) => [
              ...prev,
              {
                action: Action.EDIT,
                element: ObjectType.TABLE,
                component: "field",
                tid: tid,
                fid: data.id,
                undo: { notNull: data.notNull },
                redo: { notNull: !data.notNull },
                message: t("edit_table", {
                  tableName: table.name,
                  extra: "[field]",
                }),
              },
            ]);
            setRedoStack([]);
            updateField(tid, data.id, { notNull: !data.notNull });
          }}
        >
          ?
        </Button>
      </div>

      <div>
        <Button
          title={t("primary")}
          theme={data.primary ? "solid" : "light"}
          type={data.primary ? "primary" : "tertiary"}
          icon={<IconKeyStroked />}
          onClick={() => {
            if (layout.readOnly) return;

            setUndoStack((prev) => [
              ...prev,
              {
                action: Action.EDIT,
                element: ObjectType.TABLE,
                component: "field",
                tid: tid,
                fid: data.id,
                undo: { primary: data.primary },
                redo: { primary: !data.primary },
                message: t("edit_table", {
                  tableName: table.name,
                  extra: "[field]",
                }),
              },
            ]);
            setRedoStack([]);
            updateField(tid, data.id, { primary: !data.primary });
          }}
        />
      </div>

      <div>
        <Popover
          content={
            <div className="px-1 w-[240px] popover-theme">
              <FieldDetails data={data} tid={tid} />
            </div>
          }
          trigger="click"
          position="right"
          showArrow
        >
          <Button type="tertiary" icon={<IconMore />} />
        </Popover>
      </div>
    </div>
  );
}
