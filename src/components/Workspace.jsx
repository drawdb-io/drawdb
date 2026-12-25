import {
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
  createContext,
  useContext,
} from "react";
import { v4 as uuidv4 } from "uuid";
import ControlPanel from "./EditorHeader/ControlPanel";
import ExtensionsContext, { Slot } from "../context/ExtensionsContext";
import Canvas from "./EditorCanvas/Canvas";
import { CanvasContextProvider } from "../context/CanvasContext";
import SidePanel from "./EditorSidePanel/SidePanel";
import { DB, State } from "../data/constants";
import { db } from "../data/db";
import {
  useLayout,
  useSettings,
  useTransform,
  useDiagram,
  useUndoRedo,
  useAreas,
  useNotes,
  useTypes,
  useSaveState,
  useEnums,
  useViews,
  useNavigateWithParams,
} from "../hooks";
import FloatingControls from "./FloatingControls";
import StartModal from "./StartModal";
import { Button, Modal, Toast } from "@douyinfe/semi-ui";
import { IconAlertTriangle } from "@douyinfe/semi-icons";
import { useTranslation } from "react-i18next";
import { databases } from "../data/databases";
import { isRtl } from "../i18n/utils/rtl";
import { useMatch, useParams, useSearchParams } from "react-router-dom";
import { get, SHARE_FILENAME } from "../api/gists";
import { mergeCustomTypes } from "../utils/customTypes";
import {
  readDismissedBanners,
  addDismissedBanner,
} from "../utils/dismissedBanners";

export const IdContext = createContext({
  gistId: "",
  setGistId: () => {},
  version: "",
  setVersion: () => {},
});

const SIDEPANEL_MIN_WIDTH = 374;

export default function WorkSpace({ forcedDiagramId } = {}) {
  const [gistId, setGistId] = useState("");
  const [version, setVersion] = useState("");
  const [loadedFromGistId, setLoadedFromGistId] = useState("");
  const [title, setTitle] = useState("Untitled Diagram");
  const [resize, setResize] = useState(false);
  const [toolbarContainer, setToolbarContainer] = useState(null);
  const [width, setWidth] = useState(SIDEPANEL_MIN_WIDTH);
  const [lastSaved, setLastSaved] = useState("");
  const [showSelectDbModal, setShowSelectDbModal] = useState(false);
  const [showRestoreModal, setShowRestoreModal] = useState(false);
  const [selectedDb, setSelectedDb] = useState("");
  const [startWith, setStartWith] = useState(null);

  const [diagramSource, setDiagramSource] = useState(null);
  const [dismissedBanners, setDismissedBanners] =
    useState(readDismissedBanners);
  const pendingNewIdRef = useRef(null);
  const loadedIdRef = useRef(null);
  const loadedLastModifiedRef = useRef(null);
  const { layout, setLayout } = useLayout();
  const { settings } = useSettings();
  const { types, setTypes } = useTypes();
  const { areas, setAreas } = useAreas();
  const { notes, setNotes } = useNotes();
  const { saveState, setSaveState } = useSaveState();
  const { transform, setTransform } = useTransform();
  const { enums, setEnums } = useEnums();
  const { views, setViews } = useViews();
  const {
    tables,
    relationships,
    setTables,
    setRelationships,
    database,
    setDatabase,
    sqlHeader,
    setSqlHeader,
  } = useDiagram();
  const { undoStack, redoStack, setUndoStack, setRedoStack } = useUndoRedo();
  const { t, i18n } = useTranslation();
  let [searchParams, setSearchParams] = useSearchParams();
  const { id: routeDiagramId } = useParams();
  const loadedDiagramId = forcedDiagramId ?? routeDiagramId;
  const editorDiagramMatch = useMatch("/editor/diagrams/:id");
  const isDiagram = forcedDiagramId ? true : editorDiagramMatch;
  const isTemplate = useMatch("/editor/templates/:id");

  const navigate = useNavigateWithParams();
  const extensionValues = useContext(ExtensionsContext);
  const extensions = useMemo(() => extensionValues ?? {}, [extensionValues]);
  const cloudOnly = typeof extensions.cloudSave === "function";
  const cloudLoad = extensions.cloudLoad;

  const handleResize = (e) => {
    if (!resize) return;
    const w = isRtl(i18n.language) ? window.innerWidth - e.clientX : e.clientX;
    if (w > SIDEPANEL_MIN_WIDTH) setWidth(w);
  };

  // Memoize the payload for cloud save to avoid unnecessary recalculations
  const cloudPayload = useMemo(
    () => (targetId) => ({
      diagramId: targetId,
      database,
      name: title,
      gistId: gistId ?? "",
      lastModified: new Date(),
      tables,
      references: relationships,
      notes,
      areas,
      views,
      sqlHeader,
      pan: transform.pan,
      zoom: transform.zoom,
      ...(databases[database].hasEnums && { enums }),
      ...(databases[database].hasTypes && { types }),
    }),
    [
      database,
      title,
      gistId,
      tables,
      relationships,
      notes,
      areas,
      views,
      sqlHeader,
      transform.pan,
      transform.zoom,
      enums,
      types,
    ],
  );

  // Only include necessary dependencies for save
  const save = useCallback(async () => {
    if (searchParams.has("shareId")) {
      searchParams.delete("shareId");
      setSearchParams(searchParams, { replace: true });
    }

    if (cloudOnly && diagramSource !== "local") {
      const isNew =
        !loadedDiagramId || loadedDiagramId === "blank" || isTemplate;
      const targetId = isNew
        ? (pendingNewIdRef.current ??= uuidv4())
        : loadedDiagramId;
      try {
        await extensions.cloudSave(cloudPayload(targetId), { isNew });
        if (isNew) {
          pendingNewIdRef.current = null;
          navigate(`/editor/diagrams/${targetId}`, { replace: true });
        }
        setSaveState(State.SAVED);
        setLastSaved(new Date().toLocaleString());
      } catch (err) {
        console.warn("cloud autosave failed:", err);
        if (err?.response?.status === 402) {
          setSaveState(State.NONE);
          navigate("/checkout?tier=solo_pro");
          return;
        }
        setSaveState(State.ERROR);
      }
      return;
    }

    if (isTemplate || (!loadedDiagramId && !isTemplate && !isDiagram)) {
      const diagramId = uuidv4();
      const lastModified = new Date();
      await db.diagrams
        .add({
          diagramId,
          database: database,
          name: title,
          gistId: gistId ?? "",
          lastModified: lastModified,
          tables: tables,
          references: relationships,
          notes: notes,
          areas: areas,
          views: views,
          sqlHeader: sqlHeader,
          pan: transform.pan,
          zoom: transform.zoom,
          loadedFromGistId: loadedFromGistId,
          ...(databases[database].hasEnums && { enums: enums }),
          ...(databases[database].hasTypes && { types: types }),
        })
        .then(() => {
          navigate(`/editor/diagrams/${diagramId}`, { replace: true });
          loadedLastModifiedRef.current = lastModified;
          setSaveState(State.SAVED);
          setLastSaved(new Date().toLocaleString());
        });
    } else {
      const saved = await db.transaction("rw", db.diagrams, async () => {
        const existingDiagram = await db.diagrams
          .where("diagramId")
          .equals(loadedDiagramId)
          .first();

        if (!existingDiagram) {
          return "missing";
        }

        const loadedTimestamp = loadedLastModifiedRef.current;
        const currentTimestamp = existingDiagram.lastModified;

        if (
          loadedTimestamp == null ||
          currentTimestamp == null ||
          new Date(loadedTimestamp).getTime() !==
            new Date(currentTimestamp).getTime()
        ) {
          return false;
        }

        const lastModified = new Date();

        await db.diagrams
          .where("diagramId")
          .equals(loadedDiagramId)
          .modify({
            database: database,
            name: title,
            lastModified: lastModified,
            tables: tables,
            references: relationships,
            notes: notes,
            areas: areas,
            views: views,
            sqlHeader: sqlHeader,
            gistId: gistId ?? "",
            pan: transform.pan,
            zoom: transform.zoom,
            loadedFromGistId: loadedFromGistId,
            ...(databases[database].hasEnums && { enums: enums }),
            ...(databases[database].hasTypes && { types: types }),
          });

        loadedLastModifiedRef.current = lastModified;
        return true;
      });

      if (saved === "missing") {
        setSaveState(State.ERROR);
        Toast.error({
          content: t("Diagram not found."),
          id: "diagram-not-found",
        });
        return;
      }

      if (!saved) {
        setSaveState(State.ERROR);
        Toast.warning({
          content: t(
            "This diagram was changed in another tab. Reload it before saving.",
          ),
          id: "diagram-changed-in-another-tab",
        });
        return;
      }
      setSaveState(State.SAVED);
      setLastSaved(new Date().toLocaleString());
    }
  }, [
    cloudOnly,
    diagramSource,
    cloudPayload,
    extensions,
    searchParams,
    setSearchParams,
    isTemplate,
    isDiagram,
    loadedDiagramId,
    navigate,
    setSaveState,
    setLastSaved,
    database,
    title,
    gistId,
    tables,
    relationships,
    notes,
    areas,
    views,
    sqlHeader,
    transform.pan,
    transform.zoom,
    enums,
    types,
    loadedFromGistId,
    t,
  ]);

  const moveToCloud = useCallback(async () => {
    if (typeof extensions.cloudSave !== "function" || !loadedDiagramId) return;
    setSaveState(State.SAVING);
    const cloudId = uuidv4();
    try {
      await extensions.cloudSave(cloudPayload(cloudId), { isNew: true });
      await db.diagrams.where("diagramId").equals(loadedDiagramId).delete();
      setSaveState(State.SAVED);
      setLastSaved(new Date().toLocaleString());
      navigate(`/editor/diagrams/${cloudId}`, { replace: true });
    } catch (err) {
      console.warn("move to cloud failed:", err);
      setSaveState(State.ERROR);
    }
  }, [
    extensions,
    loadedDiagramId,
    cloudPayload,
    setSaveState,
    setLastSaved,
    navigate,
  ]);

  const onMoveToCloud =
    diagramSource === "local" && !version
      ? cloudOnly
        ? moveToCloud
        : extensions.moveToCloudUpgrade
      : undefined;

  const dismissMoveToCloud = () => {
    if (!loadedDiagramId) return;
    setDismissedBanners((prev) =>
      addDismissedBanner(prev, `move:${loadedDiagramId}`),
    );
  };

  const load = useCallback(async () => {
    const previousLoadedId = loadedIdRef.current;
    loadedIdRef.current = loadedDiagramId ?? null;

    const fetchDiagram = async (id) => {
      const localDiagram = await db.diagrams
        .where("diagramId")
        .equals(id)
        .first();
      if (localDiagram) return { diagram: localDiagram, source: "local" };

      if (typeof cloudLoad === "function") {
        const cloudDiagram = await cloudLoad(id);
        if (cloudDiagram) return { diagram: cloudDiagram, source: "cloud" };
      }
      return { diagram: null, source: null };
    };

    const applyDiagramState = (diagram) => {
      loadedLastModifiedRef.current = diagram.lastModified;
      setDatabase(diagram.database || DB.GENERIC);
      setGistId(diagram.gistId);
      setLoadedFromGistId(diagram.loadedFromGistId);
      setTitle(diagram.name);
      setTables(diagram.tables);
      setRelationships(diagram.references);
      setAreas(diagram.areas);
      setNotes(diagram.notes);
      setTransform({ pan: diagram.pan, zoom: diagram.zoom });
      setTypes(diagram.types ?? []);
      setEnums(diagram.enums ?? []);
      setViews(diagram.views ?? []);
      setSqlHeader(diagram.sqlHeader ?? "");
    };

    const resetEditorState = () => {
      loadedLastModifiedRef.current = null;
      setTables([]);
      setRelationships([]);
      setAreas([]);
      setNotes([]);
      setTypes([]);
      setEnums([]);
      setViews([]);
      setSqlHeader("");
      setUndoStack([]);
      setRedoStack([]);
      setTransform({ zoom: 1, pan: { x: 0, y: 0 } });
      setTitle("Untitled diagram");
      setGistId("");
      setLoadedFromGistId("");
      setLayout((prev) => ({ ...prev, readOnly: false }));
      setDiagramSource(null);
    };

    const loadLatestDiagram = async () => {
      let diagram;
      try {
        diagram = await db.diagrams.orderBy("lastModified").last();
      } catch (error) {
        console.log(error);
        return;
      }
      if (!diagram) {
        if (selectedDb === "") setShowSelectDbModal(true);
        return;
      }
      setDiagramSource("local");
      applyDiagramState(diagram);
      navigate(`/editor/diagrams/${diagram.diagramId}`, { replace: true });
    };

    const loadDiagram = async (id) => {
      const { diagram, source } = await fetchDiagram(id);
      if (!diagram) return;

      setDiagramSource(source);
      if (source === "local") {
        setLayout((prev) => ({ ...prev, readOnly: false }));
      } else if (typeof diagram.canWrite === "boolean") {
        setLayout((prev) => ({ ...prev, readOnly: !diagram.canWrite }));
      }
      applyDiagramState(diagram);
      setUndoStack([]);
      setRedoStack([]);
    };

    const loadTemplate = async (id) => {
      const template = await db.templates
        .where("templateId")
        .equals(id)
        .first();
      if (!template) {
        if (previousLoadedId !== loadedIdRef.current) resetEditorState();
        if (selectedDb === "") setShowSelectDbModal(true);
        return;
      }
      setDiagramSource(null);
      setDatabase(template.database || DB.GENERIC);
      setTitle(template.title);
      setTables(template.tables);
      setRelationships(template.relationships);
      setAreas(template.subjectAreas);
      setNotes(template.notes);
      setTransform({ zoom: 1, pan: { x: 0, y: 0 } });
      setUndoStack([]);
      setRedoStack([]);
      setTypes(template.types ?? []);
      setEnums(template.enums ?? []);
      setViews(template.views ?? []);
      setSqlHeader(template.sqlHeader ?? "");
    };

    const loadFromGist = async (shareId, diagramId = null) => {
      try {
        const { data } = await get(shareId);
        const parsed = JSON.parse(data.files[SHARE_FILENAME].content);
        setDiagramSource(null);
        setUndoStack([]);
        setRedoStack([]);
        setGistId(shareId);
        setLoadedFromGistId(shareId);
        setDatabase(parsed.database);
        setTitle(parsed.title);
        setTables(parsed.tables);
        setRelationships(parsed.relationships);
        setNotes(parsed.notes);
        setAreas(parsed.subjectAreas);
        setTransform(parsed.transform);
        setTypes(parsed.types ?? []);
        setEnums(parsed.enums ?? []);
        setViews(parsed.views ?? []);
        setSqlHeader(parsed.sqlHeader ?? "");
        if (parsed.customTypes) mergeCustomTypes(parsed.customTypes);
        if (diagramId) {
          navigate(`/editor/diagrams/${diagramId}`, { replace: true });
        }
      } catch (e) {
        console.log(e);
        setSaveState(State.FAILED_TO_LOAD);
      }
    };

    const shareId = searchParams.get("shareId");
    if (shareId) {
      const existingDiagram = await db.diagrams.get({
        loadedFromGistId: shareId,
      });
      loadedLastModifiedRef.current = existingDiagram?.lastModified ?? null;
      await loadFromGist(shareId, existingDiagram?.diagramId || null);
      return;
    }

    if (!loadedDiagramId) {
      if (cloudOnly) {
        if (previousLoadedId != null) resetEditorState();
        if (selectedDb === "") setShowSelectDbModal(true);
        return;
      }
      await loadLatestDiagram();
      return;
    }

    if (isDiagram && loadedDiagramId) {
      await loadDiagram(loadedDiagramId);
      return;
    }

    if (isTemplate && loadedDiagramId) {
      await loadTemplate(loadedDiagramId);
      return;
    }
  }, [
    cloudLoad,
    setTransform,
    setRedoStack,
    setUndoStack,
    setRelationships,
    setTables,
    setAreas,
    setNotes,
    setTypes,
    setDatabase,
    setEnums,
    setViews,
    setSqlHeader,
    selectedDb,
    setSaveState,
    setLayout,
    searchParams,
    navigate,
    isDiagram,
    isTemplate,
    loadedDiagramId,
    cloudOnly,
  ]);

  const returnToCurrentDiagram = async () => {
    await load();
    setLayout((prev) => ({ ...prev, readOnly: false }));
    setVersion(null);
  };

  useEffect(() => {
    if (
      tables?.length === 0 &&
      areas?.length === 0 &&
      notes?.length === 0 &&
      views?.length === 0 &&
      types?.length === 0 &&
      enums?.length === 0 &&
      undoStack.length === 0 &&
      redoStack.length === 0
    )
      return;

    if (settings.autosave) {
      setSaveState(State.SAVING);
    }
  }, [
    undoStack,
    redoStack,
    settings.autosave,
    tables?.length,
    areas?.length,
    notes?.length,
    views?.length,
    types?.length,
    enums?.length,
    relationships?.length,
    title,
    gistId,
    sqlHeader,
    setSaveState,
  ]);

  useEffect(() => {
    if (!settings.autosave || tables.length === 0) return;

    const timer = setTimeout(() => setSaveState(State.SAVING), 500);
    return () => clearTimeout(timer);
  }, [transform.zoom, settings.autosave, tables.length, setSaveState]);

  useEffect(() => {
    if (layout.readOnly) return;

    if (saveState !== State.SAVING) return;

    save();
  }, [saveState, layout, save]);

  useEffect(() => {
    document.title = "Editor | drawDB";

    load();
  }, [load]);

  return (
    <div className="h-full flex flex-col overflow-hidden theme">
      <IdContext.Provider value={{ gistId, setGistId, version, setVersion }}>
        <ControlPanel
          title={title}
          setTitle={setTitle}
          lastSaved={lastSaved}
          setLastSaved={setLastSaved}
          toolbarContainer={toolbarContainer}
          startWith={startWith}
          setStartWith={setStartWith}
          onBackToStart={() => setShowSelectDbModal(true)}
          onMoveToCloud={onMoveToCloud}
        />
      </IdContext.Provider>
      <div
        className="flex h-full overflow-y-auto"
        onPointerUp={(e) => e.isPrimary && setResize(false)}
        onPointerLeave={(e) => e.isPrimary && setResize(false)}
        onPointerMove={(e) => e.isPrimary && handleResize(e)}
        onPointerDown={(e) => {
          // Required for onPointerLeave to trigger when a touch pointer leaves
          // https://stackoverflow.com/a/70976017/1137077
          e.target.releasePointerCapture(e.pointerId);
        }}
        style={isRtl(i18n.language) ? { direction: "rtl" } : {}}
      >
        {layout.sidebar && (
          <SidePanel resize={resize} setResize={setResize} width={width} />
        )}
        <div className="relative flex-1 min-w-0 h-full overflow-hidden">
          <CanvasContextProvider className="h-full w-full">
            <Canvas saveState={saveState} setSaveState={setSaveState} />
          </CanvasContextProvider>
          <Slot name="canvas-overlay" />
          {layout.toolbar && (
            <div
              ref={setToolbarContainer}
              className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20"
            />
          )}
          {version && (
            <div className="absolute right-8 top-2 space-x-2">
              <Button
                icon={<i className="fa-solid fa-rotate-right mt-0.5"></i>}
                onClick={() => setShowRestoreModal(true)}
              >
                {t("restore_version")}
              </Button>
              <Button
                type="tertiary"
                onClick={returnToCurrentDiagram}
                icon={<i className="bi bi-arrow-return-right mt-1"></i>}
              >
                {t("return_to_current")}
              </Button>
            </div>
          )}
          {typeof onMoveToCloud === "function" &&
            !dismissedBanners.has(`move:${loadedDiagramId}`) && (
              <div className="pointer-events-none absolute inset-x-0 top-3 z-50 flex justify-center">
                <div className="pointer-events-auto flex items-center gap-3 rounded-full border border-blue-300 bg-blue-50 px-5 py-1.5 shadow-md dark:border-sky-900/50 dark:bg-sky-900/30">
                  <i className="bi bi-hdd" />
                  <span className="text-sm">{t("move_to_cloud_prompt")}</span>
                  <Button size="small" theme="solid" onClick={onMoveToCloud}>
                    {t("move")}
                  </Button>
                  <Button
                    size="small"
                    theme="borderless"
                    type="tertiary"
                    aria-label={t("dismiss")}
                    icon={<i className="bi bi-x-lg" />}
                    onClick={dismissMoveToCloud}
                  />
                </div>
              </div>
            )}
          {!(layout.sidebar || layout.toolbar || layout.header) && (
            <div className="fixed right-5 bottom-4">
              <FloatingControls />
            </div>
          )}
        </div>
        <Slot name="right-panel" />
      </div>
      <StartModal
        visible={showSelectDbModal}
        onStart={(database, option) => {
          setSelectedDb(database);
          setDatabase(database);
          setShowSelectDbModal(false);
          if (option.modal) setStartWith(option);
        }}
        onTemplate={(templateId) => {
          setShowSelectDbModal(false);
          navigate(`/editor/templates/${templateId}`, { replace: true });
        }}
      />
      <Modal
        visible={showRestoreModal}
        centered
        closable
        onCancel={() => setShowRestoreModal(false)}
        title={
          <span className="flex items-center gap-2">
            <IconAlertTriangle className="text-amber-400" size="extra-large" />{" "}
            {t("restore_version")}
          </span>
        }
        okText={t("continue")}
        cancelText={t("cancel")}
        onOk={() => {
          setLayout((prev) => ({ ...prev, readOnly: false }));
          setShowRestoreModal(false);
          setVersion(null);
        }}
      >
        {t("restore_warning")}
      </Modal>
    </div>
  );
}
